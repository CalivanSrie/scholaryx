'use strict';

const confirmedAdvisorId = (student) => (student && student.advisorId && student.advisorRecords === student.advisorId && student.advisorId !== student.id ? student.advisorId : null);

const isConfirmedAdvisor = (user, student) => Boolean(user && user.id) && confirmedAdvisorId(student) === user.id;

module.exports = { confirmedAdvisorId, isConfirmedAdvisor };
